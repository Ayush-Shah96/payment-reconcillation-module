import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
export function cn(...inputs) {
    return twMerge(clsx(inputs));
}
export function normalizeKey(name) {
    return name.trim().toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}
export function formatCurrency(amount) {
    const num = typeof amount === 'string' ? parseFloat(amount) : (amount ?? 0);
    if (isNaN(num))
        return '0';
    return new Intl.NumberFormat('en-IN', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
    }).format(num);
}
export function formatDate(date) {
    if (!date)
        return '-';
    const d = typeof date === 'string' ? new Date(date) : date;
    if (isNaN(d.getTime()))
        return '-';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const dd = String(d.getDate()).padStart(2, '0');
    const mmm = months[d.getMonth()];
    const yy = String(d.getFullYear()).slice(-2);
    return `${dd}-${mmm}-${yy}`;
}
// Business dates are defined in IST (matches BUSINESS_TIMEZONE on the backend).
// Do not derive date-only strings with toISOString(): it returns the UTC date,
// which is the previous day between 00:00 and 05:30 IST.
export const BUSINESS_TIMEZONE = 'Asia/Kolkata';
export function todayISO(date = new Date()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
export function addDaysISO(days, date = new Date()) {
    return todayISO(new Date(date.getTime() + days * 86400000));
}
// TO mails: prefer the new `toMails` array, then legacy `emails`, then email1/2/3.
export function getCustomerEmails(c) {
    if (!c)
        return [];
    const legacy = [c.email1, c.email2, c.email3].filter((e) => !!e && !!e.trim());
    const arr = Array.isArray(c.emails) ? (c.emails.filter((e) => !!e && !!e.trim())) : [];
    const toMails = Array.isArray(c.toMails) ? (c.toMails.filter((e) => !!e && !!e.trim())) : [];
    if (toMails.length > 0)
        return toMails;
    if (arr.length > 0)
        return arr;
    return legacy;
}
// CC mails: the new `ccMails` array.
export function getCustomerCcEmails(c) {
    if (!c)
        return [];
    const ccMails = Array.isArray(c.ccMails) ? (c.ccMails.filter((e) => !!e && !!e.trim())) : [];
    return ccMails;
}
// Build all email-related DB fields from TO + CC lists.
// `emails` and email1/2/3 stay in sync with the TO list for backward compatibility.
export function buildEmailFields(toMails, ccMails) {
    const to = toMails.filter(e => !!e && !!e.trim());
    const cc = ccMails.filter(e => !!e && !!e.trim());
    return {
        toMails: to,
        ccMails: cc,
        emails: to,
        ...syncEmailColumns(to),
    };
}
export function syncEmailColumns(emails) {
    return {
        email1: emails[0]?.trim() || null,
        email2: emails[1]?.trim() || null,
        email3: emails[2]?.trim() || null,
    };
}
// Extract valid email addresses from arbitrary text — handles plain lists AND
// Outlook/Thunderbird pasted formats like "Name" <email@x.com>; "Name2" <email2@x.com>
export function extractEmails(text) {
    if (!text)
        return [];
    const matches = String(text).match(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g);
    if (!matches)
        return [];
    return [...new Set(matches.map(e => e.trim()).filter(Boolean))];
}
// Parse a raw list of email inputs (each may contain multiple emails / Outlook format)
export function sanitizeEmailList(input) {
    if (!Array.isArray(input))
        return [];
    const out = [];
    for (const item of input) {
        out.push(...extractEmails(String(item ?? '')));
    }
    return [...new Set(out)].slice(0, 100);
}
export function daysOverdue(dueDate) {
    if (!dueDate)
        return 0;
    const due = typeof dueDate === 'string' ? new Date(dueDate) : dueDate;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    due.setHours(0, 0, 0, 0);
    return Math.floor((today.getTime() - due.getTime()) / (1000 * 60 * 60 * 24));
}
export function agingBucket(days) {
    if (days < 0)
        return 'not-due';
    if (days === 0)
        return 'current';
    if (days <= 30)
        return '1-30';
    if (days <= 60)
        return '31-60';
    if (days <= 90)
        return '61-90';
    return '90+';
}
export function agingColor(days) {
    if (days < 0)
        return 'text-green-600';
    if (days === 0)
        return 'text-green-600';
    if (days <= 30)
        return 'text-yellow-600';
    if (days <= 60)
        return 'text-orange-500';
    if (days <= 90)
        return 'text-red-500';
    return 'text-red-700';
}
export function agingBadgeColor(days) {
    if (days < 0)
        return 'bg-green-100 text-green-800';
    if (days === 0)
        return 'bg-green-100 text-green-800';
    if (days <= 30)
        return 'bg-yellow-100 text-yellow-800';
    if (days <= 60)
        return 'bg-orange-100 text-orange-800';
    if (days <= 90)
        return 'bg-red-100 text-red-800';
    return 'bg-red-200 text-red-900';
}
// ── Location groups ──────────────────────────────────────────────────────────
// Resolve a single customer-location tag for an invoice. This is the customer's
// location/address (Location, Address, place columns) — NOT Branch, which is the
// office/branch of the seller. Priority is the denormalized `location` column,
// then the Location/Address/place field. Returns '' when there is no location tag.
export function getInvoiceLocationKey(inv) {
    if (!inv)
        return '';
    if (inv.location && String(inv.location).trim())
        return String(inv.location).trim();
    const ef = (inv.extraFields ?? {});
    for (const k of ['Location', 'Address', 'place']) {
        const v = ef[k];
        if (v !== undefined && v !== null && String(v).trim())
            return String(v).trim();
    }
    return '';
}
export const LOCATION_TAG_KEYS = ['Location', 'Address', 'place'];
// Sentinel used to represent invoices that carry no location tag at all, so the
// split modal can offer grouping them into a group ("No Location mentioned").
export const BLANK_LOCATION = '__BLANK_LOCATION__';
export const BLANK_LOCATION_LABEL = 'No Location mentioned / Blank Location';
