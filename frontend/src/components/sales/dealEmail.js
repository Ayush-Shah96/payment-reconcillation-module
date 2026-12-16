/* The four offer formats (BT order, Delivered, Ex Works, Cipla) and the withdrawal notice.
   Wording follows the sample emails the team sends today. Typed values are wrapped with mark() so they
   show in bold italics, and missing values show as red [brackets]. */
export const DEAL_TYPES = [
  { key: 'bt', label: 'BT order', hint: 'Bond transfer basis' },
  { key: 'delivered', label: 'Delivered', hint: 'Delivered to buyer plant' },
  { key: 'exworks', label: 'Ex Works', hint: 'Ex stocks / ex port' },
  { key: 'cipla', label: 'Cipla', hint: 'Tanker, per litre table' },
];
export const dealLabel = (k) => DEAL_TYPES.find((d) => d.key === k)?.label || '';

const up = (s) => String(s || '').toUpperCase();
const cust = (c) => up(String(c.name || '').split(/[\s(,.-]+/)[0] || c.name);

export function buildDealEmail(type, { mark, customer, items, form, validityLine, signature }) {
  const v = (x, blank) => (x ? mark(x) : blank);
  const prodNames = items.map((i) => i.product).filter(Boolean);
  const subjProduct = prodNames.length ? up(prodNames.join(' / ')) : '[PRODUCT]';
  const place = form.deliver || '';
  const kg = (i) => (i.rate ? mark(`@Rs.${i.rate}/Kg*`) : '[rate]');
  const qty = (i) => (i.qty ? mark(`${i.qty} MT`) : 'To be discussed');
  const pay = form.payText || '[payment]';
  const revert = 'Please revert with your interest/order within the validity of our offer.';
  const hello = `Dear ${form.contact && form.contact !== 'Sir/Madam' ? form.contact : 'Sir'},`;
  const sig = `\n\n${signature}`;
  const extra = form.notes ? `\n${form.notes}\n` : '';
  const list = items.length ? items : [{ product: '', qty: '', rate: '' }];

  if (type === 'bt') {
    const where = place ? up(place) : '[PLACE]';
    const blocks = list.map((i, n) => [
      list.length > 1 ? `${n + 1}.` : null,
      `Item        : ${v(i.product, '[product]')}`,
      `Rate        : ${kg(i)} CIF on B/T basis against your advance licence, Ex-${v(place, '[place]')}, Including survey, clearance, storage for 60 days, wharfage, supervision of cargo handling Etc`,
      `Quantity    : ${qty(i)} / As per mutual understanding`,
    ].filter(Boolean).join('\n')).join('\n\n');
    return {
      subject: `${cust(customer)} : OFFER : ${subjProduct} : EX ${where} : BOND TRANSFER BASIS`,
      body: `${hello}\n\nOur offer validity: ${validityLine} / strictly subject to final reconfirmation from our end / Subject to stocks remaining unsold\n\nPlease find our offer as under:-\n\n${blocks}\n\nDelivery    : ${v(form.delivery, 'From our incoming vessel (As per mutual understanding)')}\n\nPayment     : ${pay}\n${extra}\n*Note : During the free storage period, 0.5% operational/evaporation loss will be to your A/c. If the material is lifted after the completion of the free storage period 60 Days then entire losses/shortages will be to your A/c. Additional storage charges @Rs.1000/- per Mt/Per month will be charged after the completion of the free storage period.\n\n${revert}${sig}`,
    };
  }
  if (type === 'delivered') {
    const blocks = list.map((i) => [
      `Item        : ${v(i.product, '[product]')}`,
      `Rate        : ${kg(i)} + 18% IGST, Delivered to your ${v(place, '[place]')}`,
      `Quantity    : ${qty(i)}`,
    ].join('\n')).join('\n\n');
    return {
      subject: `${cust(customer)} : OFFER : ${subjProduct} : DELIVERED TO ${place ? up(place) : '[PLACE]'}`,
      body: `Dear Team ${customer.name},\n\nOur offer validity: ${validityLine} / Subject to stocks remaining unsold.\n\nWe are pleased to offer you as under:-\n\n${blocks}\n\nDelivery    : Delivered to your ${v(place, '[place]')}\n\nPayment     : ${pay}\n${extra}\n*Note : Transit/Operational/Evaporation loss upto 0.5% will be to your A/c. Lifting to be done strictly within 30 days from the date of your confirmation OR after that it will be seller’s option to give balance quantity or not\n\n${revert}\n\nRemarks : D.O. will be issued only after receipt of the scan copy of your formal PO. In your PO all the above terms & conditions should be mentioned.${sig}`,
    };
  }
  if (type === 'exworks') {
    const blocks = list.map((i) => [
      `Item        : ${v(i.product, '[product]')}`,
      `Rate        : ${kg(i)} + 18% GST (9% CGST & 9% SGST), Ex-${v(place, '[place]')}`,
      `Quantity    : ${qty(i)}`,
    ].join('\n')).join('\n\n');
    return {
      subject: `${cust(customer)} : OFFER : ${subjProduct} : EX-${place ? up(place) : '[PLACE]'}`,
      body: `${hello}\n\nOur offer validity (strict): ${validityLine} / Our below offer is strictly subject to final reconfirmation from our end which please note / Subject to stocks remaining unsold\n\nPlease find our offer as under:-\n\n${blocks}\n\nDelivery    : ${v(form.delivery, 'Ready, Ex-Stocks')}\n\nPayment     : ${pay}\n${extra}\n${revert}\n\n*Remarks : Material to be lifted strictly within 04 days from the date of your confirmation/04 days from the date of arrival of the vessel (In case of the incoming consignment) OR after that it will be the seller’s option to give the balance quantity or not.${sig}`,
    };
  }
  // Cipla: bulk tanker, delivered basis, price per litre
  const fr = form.freight && !/^e$/i.test(form.freight) ? form.freight : '';
  const rows = list.map((i) => {
    const basic = Number(i.rate) || 0;
    const f = Number(fr) || 0;
    const delivered = basic && f ? (basic + f).toFixed(2) : '';
    return [
      `Item        : ${v(i.product ? `${up(i.product)} – in bulk tanker load` : '', '[product]')}`,
      `Qty         : To Be Discussed - As per mutual Understanding`,
      `Basic rate per ltr : ${i.rate ? mark(`Rs ${i.rate}`) : '[rate]'}`,
      `Freight per ltr    : ${fr ? mark(`Rs ${fr}`) : '[freight]'}`,
      `Delivered price per ltr : ${delivered ? mark(`Rs ${delivered}`) : '[rate + freight]'}`,
    ].join('\n');
  }).join('\n\n');
  return {
    subject: `${cust(customer)} : OFFER : ${subjProduct} : DELIVERED BASIS`,
    body: `Dear Sir,\n\nWe are pleased to offer as under:\n\n${rows}\n\nLocation    : ${v(place, '[location]')}\nTanker size : ${v(form.tanker, '16 MT / 10 MT')}\nSpecific gravity : 0.78\nDelivery    : ${v(form.delivery, '(As per mutual understanding)')}\nStorage     : Up to 60 days; after that it is the seller’s option to cancel.\nPayment     : ${pay}\nValidity    : ${validityLine}\nBillings    : in Kgs. Operational/evaporation loss up to 0.5% to buyer’s A/c.\n${extra}\nNOTE: No material will be reserved without a formal PO copy. Please raise the PO in favour of CHEMNINE LLP & CO, Mumbai. Rs 2000/day detention if the tanker is not unloaded within 24 hours. Delivery is subject to tanker availability.\n\n${revert}${sig}`,
  };
}

export function buildWithdrawEmail({ mark, customer, items, form, validityLine, signature, offeredAt }) {
  const names = items.map((i) => i.product).filter(Boolean);
  const subjProduct = names.length ? up(names.join(' / ')) : '[PRODUCT]';
  const lines = items.filter((i) => i.product || i.rate).map((i) => `• ${mark(i.product || '[product]')}${i.rate ? ` @Rs.${i.rate}/Kg*` : ''}${i.qty ? ` · ${i.qty} MT` : ''}`).join('\n');
  return {
    subject: `${cust(customer)} : OFFER WITHDRAWN : ${subjProduct}`,
    body: `Dear ${form.contact && form.contact !== 'Sir/Madam' ? form.contact : 'Sir'},\n\nWith reference to our offer sent ${offeredAt || 'today'}${lines ? ' for:\n\n' + lines + '\n' : ' '}\nWe hereby withdraw the said offer with immediate effect. Please treat it as cancelled; no order against it will be accepted.\n${form.reason ? `\nReason: ${form.reason}\n` : ''}\nWe will revert with a fresh offer if required.\n\nRegrets for the inconvenience.\n\n${signature}`,
  };
}
