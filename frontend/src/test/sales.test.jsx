import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import fixtures from './fixtures/fixtures.json';

// Route every API call to the real responses captured from the Corporate backend.
let who = 'hiten';
const calls = [];
vi.mock('@/lib/apiFetch', () => ({
  apiFetch: vi.fn(async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    const method = init.method || 'GET';
    let body = {};
    if (method === 'GET') {
      if (url.startsWith('/api/sales/boot')) body = fixtures[`/api/sales/boot|${who}`];
      else if (url.startsWith('/api/sales/leaderboard')) body = fixtures.lb;
      else if (url.startsWith('/api/sales/series')) body = fixtures.series;
      else if (url.startsWith('/api/sales/admin/offers')) body = fixtures.offers;
      else if (url.startsWith('/api/sales/admin/by-salesperson')) body = fixtures.byp;
      else if (url.startsWith('/api/sales/admin/team-table')) body = fixtures.team;
      else if (url.startsWith('/api/sales/admin/person')) body = fixtures.person;
    } else {
      body = { success: true };
    }
    return { ok: true, status: 200, json: async () => body };
  }),
}));

import SalesPage from '@/components/sales/SalesPage';
import { buildEmail, buildEml, OPEN, CLOSE, plain } from '@/components/sales/email';
import { shortName, lineValue, freightFrom, payFrom, validityText } from '@/components/sales/util';
import { DEFAULT_TEMPLATE } from '@/components/sales/Dialogs';
import { reportRows, buildDayReport, DEFAULT_REPORT_TEMPLATE } from '@/components/sales/dayReport';

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  window.confirm = () => true;
});

describe('pure helpers', () => {
  it('short names follow the C9 rule', () => {
    expect(shortName('ALKYL AMINES CHEMICALS LTD')).toBe('ALKYL CHEMICALS');
    expect(shortName('SHEENLAC PAINTS PRIVATE LIMITED')).toBe('SHEENLAC PAINTS');
    expect(shortName('KANSAI NEROLAC')).toBe('KANSAI NEROLAC');
  });
  it('value in crore: MT × 1000 × rate ÷ 1e7', () => {
    expect(lineValue(2.5, 80)).toBeCloseTo(0.02, 6);
    expect(lineValue('', '')).toBe(0);
  });
  it('pay and freight shortcuts', () => {
    expect(payFrom('45')).toBe('45 days');
    expect(payFrom('L')).toBe('LC');
    expect(freightFrom('E')).toBe('Ex');
    expect(freightFrom('1500')).toBe('₹1,500');
  });
  it('validity wording', () => {
    expect(validityText({ mode: 'hours', hours: '4' }, '2026-12-16')).toBe('4 hours from the time of this email');
    expect(validityText({ mode: 'time', time: '17:00' }, '2026-12-16')).toBe('till 5:00 PM today, 16 Dec 2026');
  });
});

describe('offer email', () => {
  const tpl = DEFAULT_TEMPLATE;
  const customer = { name: 'ACME CHEMICALS LTD', contact: 'Mr Shah', signature: '' };
  const user = { name: 'Hiten' };
  const products = [{ name: 'SOLVENT C-9', code: 'C9' }];
  it('marks typed values and resolves product codes', () => {
    const e = buildEmail({ tpl, customer: { ...customer, contact_name: 'Mr Shah' }, form: {
      items: [{ product: 'C9', qty: '2', rate: '80' }], deliver: 'Kandla', pay: '45', freight: 'E', contact: 'Mr Shah' },
      user, validity: { mode: 'hours', hours: '4' }, todayIso: '2026-12-16', products });
    expect(e.marked).toContain(`${OPEN}SOLVENT C-9${CLOSE}`);
    expect(e.marked).toContain(`${OPEN}2 MT${CLOSE}`.replace('2 MT', '2'));
    expect(e.text).toContain('Dear Mr Shah');
    expect(e.text).toContain('Freight: Ex');
    expect(e.text).toContain('Regards,\nHiten');
    expect(e.blanks).toEqual([]);
  });
  it('blank boxes are listed and shown in brackets', () => {
    const e = buildEmail({ tpl, customer, form: { items: [{ product: 'C9', qty: '', rate: '' }], deliver: '', pay: '', freight: '', contact: 'Sir/Madam' },
      user, validity: { mode: 'hours', hours: '4' }, todayIso: '2026-12-16', products });
    expect(e.blanks).toEqual(expect.arrayContaining(['quantity', 'price', 'dispatch from', 'payment terms', 'freight']));
    expect(plain(e.marked)).toContain('[qty]');
  });
  it('.eml is an unsent Outlook draft with both body parts', () => {
    const eml = buildEml({ to: 'buyer@x.com', cc: 'acc@x.com', subject: 'Offer: C9 – Chem Nine', text: 'Hello Quantity: 2', marked: 'Hello' });
    expect(eml).toContain('X-Unsent: 1');
    expect(eml).toContain('To: buyer@x.com');
    expect(eml).toContain('multipart/alternative');
    expect(eml.match(/Content-Type: text\/(plain|html)/g).length).toBe(2);
  });
});

describe('salesperson screen', () => {
  it('lists own customers with the Offered today panel and scorecard', async () => {
    who = 'hiten';
    render(<SalesPage />);
    expect(await screen.findByRole('button', { name: /My scorecard/ })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Filter' })).toBeTruthy();
    const first = fixtures['/api/sales/boot|hiten'].customers[0].name;
    expect(screen.getAllByText(first, { exact: false }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /My scorecard/ }));
    expect(await screen.findByRole('dialog', { name: 'My scorecard' })).toBeTruthy();
    expect(screen.getByText(/Streak/)).toBeTruthy();
    expect(screen.queryByText('Leaderboard', { exact: false })).toBeNull();
    expect(screen.queryByText('This week')).toBeNull();
  });

  it('ticking Offered saves the entry for that customer', async () => {
    who = 'hiten';
    render(<SalesPage />);
    const c = fixtures['/api/sales/boot|hiten'].customers.find((x) => !x.offered_today);
    const box = await screen.findByLabelText(`Offered ${c.name}`);
    fireEvent.click(box);
    await waitFor(() => expect(calls.some((x) => x.method === 'POST' && x.url === '/api/sales/entries')).toBe(true));
    const sent = JSON.parse(calls.find((x) => x.url === '/api/sales/entries').body);
    expect(sent).toMatchObject({ customer_id: c.id, offered: true });
  });

  it('Sold opens the product boxes; Email opens the offer form', async () => {
    who = 'hiten';
    render(<SalesPage />);
    const c = fixtures['/api/sales/boot|hiten'].customers[0];
    fireEvent.click(await screen.findByLabelText(`Sold ${c.name}`));
    expect(await screen.findByLabelText('Product')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(`Email offer to ${c.name}`));
    expect(await screen.findByText(/Email offer ·/)).toBeTruthy();
  });

  it('Review day shows the new columns and a draft step for the team lead', async () => {
    who = 'hiten';
    render(<SalesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Review day' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review day' });
    expect(within(dialog).getByRole('button', { name: 'Confirm and save' })).toBeTruthy();
    for (const h of ['Date', 'Freight']) expect(within(dialog).getByRole('columnheader', { name: h })).toBeTruthy();
  });
});

describe('day report', () => {
  const offers = [
    { id: 2, customer: 'NEW <CO> LTD', entry_date: '2026-12-16', sold: false, lines: [] },
    { id: 1, customer: 'ALKYL AMINES CHEMICALS LTD', entry_date: '2026-12-16', sold: true,
      lines: [{ product: 'VINYL ACETATE MONOMER', qty: 90, rate: 89, deliver: 'Mumbai', freight: '1500' }] },
  ];
  it('lists sold lines first, with date, freight and value in crore', () => {
    const rows = reportRows(offers);
    expect(rows[0]).toMatchObject({ date: '16 Dec 2026', customer: 'ALKYL CHEMICALS', status: 'Sold', freight: '₹1,500', value: '0.801' });
    expect(rows[1]).toMatchObject({ status: 'Offered', value: '' });
  });
  it('fills the template, escapes the HTML and makes an unsent draft', () => {
    const r = buildDayReport({ template: DEFAULT_REPORT_TEMPLATE, lead: 'Dharmesh', name: 'Hiten', offers, todayIso: '2026-12-16' });
    expect(r.subject).toBe('Day report: Hiten – 16 Dec 2026');
    expect(r.text).toContain('Dear Dharmesh');
    expect(r.text).toContain('Freight: ₹1,500');
    expect(r.html).toContain('<table');
    expect(r.html).toContain('&lt;CO&gt;');
    expect(r.html).not.toContain('{');
    expect(buildEml({ to: 'lead@x.com', cc: '', subject: r.subject, text: r.text, html: r.html })).toContain('X-Unsent: 1');
  });
});

describe('admin screens', () => {
  it('every admin tab renders from the real responses', async () => {
    who = 'dharmesh';
    render(<SalesPage />);
    expect(await screen.findByRole('tab', { name: 'Offered' })).toBeTruthy();
    expect(await screen.findByText('By salesperson')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Overdue offers' }));
    expect(await screen.findByText(/Overdue by salesperson/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Salespeople' }));
    expect((await screen.findAllByText(/Company average/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Leaderboard' }));
    expect(await screen.findByRole('group', { name: 'Leaderboard period' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Customers' }));
    expect(await screen.findByText('Upload or paste a list')).toBeTruthy();
    expect(screen.getByText('Add customer')).toBeTruthy();
  });

  it('upload preview calls the import endpoint with apply=false', async () => {
    who = 'dharmesh';
    render(<SalesPage />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Customers' }));
    fireEvent.click(await screen.findByText('Upload or paste a list'));
    const area = await screen.findByPlaceholderText(/Paste from Excel/);
    fireEvent.change(area, { target: { value: 'Customer,Salesperson\nNEW CO LTD,Umang' } });
    fireEvent.click(screen.getByText('Preview'));
    await waitFor(() => expect(calls.some((x) => x.url === '/api/sales/customers/import' && JSON.parse(x.body).apply === false)).toBe(true));
  });
});
