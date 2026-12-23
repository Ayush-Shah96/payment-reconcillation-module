/* Built-in offer formats. They follow the emails the team sends today (Cipla, Alivus, Simalin, Deccan).
   Like the Dashboard templates, the defaults live here and the database only keeps what an admin changed or added.

   Body tags:  [b] bold  [u] underline  [red] red  [hl] yellow highlight
   Tokens:     {{CUSTOMER_NAME}} {{SALUTATION}} {{CONTACT}} {{PRODUCTS}} {{PRODUCTS_UPPER}} {{LOCATION_FROM}} {{LOCATION_TO}} {{LOCATIONS}}
               {{PAYMENT_TERMS}} {{DELIVERY}} {{VALIDITY}} {{OFFER_TABLE}} {{NOTES}} {{SIGNATURE}} ...
   Repeated per product:  {{EACH_ITEM}} ... {{/EACH_ITEM}} using {{ITEM}} {{ITEM_RATE}} {{ITEM_QTY}} {{ITEM_FROM}} ...
   Box the salesperson fills in:  {{INPUT:Label=default}}
   Optional part, kept only when its value was given:  {{IF:LOCATION_TO}} to {{LOCATION_TO}}{{/IF}}
     several conditions: {{IF:A,B}} needs both; {{IF:A,!B}} needs A and no B.
   A line whose optional value (location, payment terms, delivery, quantity, a box ...) was left empty is left out of the email. */
export const COLUMN_LABELS = {
  item: 'Item', qty: 'Quantity', rate: 'Rate (Rs/Kg)', loc_from: 'Location From', loc_to: 'Location To', loc_ex: 'Ex Location',
  delivery: 'Delivery', payment: 'Payment Terms', validity: 'Validity', tanker: 'Tanker size', qty_req: 'Qty requirement',
  location: 'Location', basic_ltr: 'Basic rate per ltr', freight_ltr: 'Freight per ltr', delivered_ltr: 'Delivered Price/lit.',
};

const REVERT = 'Please revert with your interest/order within the validity of our offer.';
const SIGN = '\n\n{{SIGNATURE}}';

export const BUILTIN_FORMATS = [
  {
    key: 'bt', name: 'BT order', kind: 'offer', sort: 1, builtin: true, active: true,
    hint: 'Bond transfer basis, one block per product (as the Alivus email)',
    subject: '{{CUSTOMER_CODE}} : OFFER : {{PRODUCTS_UPPER}}{{IF:LOCATION_FROM}} : EX {{LOCATION_FROM_UPPER}}{{/IF}} : BOND TRANSFER BASIS',
    columns: [], caption: '',
    delivery: 'From our incoming vessel ( As per mutual understanding )',
    payment: 'Licence to be submitted/Duty to pay at the time of clearance & balance within sharp 90 days from the date of BT',
    body: `Dear {{SALUTATION}},

Our offer is valid {{VALIDITY}} / Our below offer is strictly subject to final reconfirmation from our end which please note / Subject to stocks remaining unsold

As required by you, we are pleased to offer you as under:-

{{EACH_ITEM}}Item : {{ITEM}}
Rate : @Rs.{{ITEM_RATE}}/Kg* CIF on B/T basis against your advance licence{{IF:ITEM_FROM}}, Ex-{{ITEM_FROM}}{{/IF}}, Including survey, clearance, storage for 60 days, wharfage, supervision of cargo handling Etc.......
Freight : @Rs.{{ITEM_FREIGHT}}/Kg
Quantity : {{ITEM_QTY_FULL}}
{{IF:MULTI}}-----------------------------------------------------------------------------------------------------------------------------------
{{/IF}}{{/EACH_ITEM}}
Delivery : {{DELIVERY}}

Quantity : To be discussed / As Per Mutual understanding
Payment Terms : {{PAYMENT_TERMS}}
{{NOTES}}
*Note : During the free storage period, 0.5% operational/evaporation loss will be to your A/c. If the material is lifted after the completion of the free storage period 60 Days then entire losses/shortages will be to your A/c. Additional storage charges @Rs.1000/- per Mt/Per month will be charged after the completion of the free storage period.

${REVERT}${SIGN}`,
  },
  {
    key: 'delivered', name: 'Delivered', kind: 'offer', sort: 2, builtin: true, active: true,
    hint: 'Delivered to the buyer plant (as the Deccan email)',
    subject: '{{CUSTOMER_CODE}} : OFFER : {{PRODUCTS_UPPER}} : DELIVERED{{IF:LOCATION_TO}} TO {{LOCATION_TO_UPPER}}{{/IF}}',
    columns: [], caption: '',
    delivery: '',                    // the Rate line already says where it is delivered from and to; a Delivery line appears only when you type one
    payment: 'Within 90 Days from the date of dispatch',
    body: `Dear {{SALUTATION}},

Our offer is valid {{VALIDITY}} / Subject to stocks remaining unsold.

We are pleased to offer you as under:-

{{EACH_ITEM}}Item : {{ITEM}}
Rate : @Rs.{{ITEM_RATE}}/Kg* + 18% IGST (9% CGST + 9% SGST), Delivered{{IF:ITEM_FROM}} from {{ITEM_FROM}}{{/IF}}{{IF:LOCATION_TO}} to your {{LOCATION_TO}}{{/IF}}
{{IF:ITEM_QTY}}Quantity : {{ITEM_QTY_TBD}}
{{/IF}}{{IF:MULTI}}------------------------------------------------------------------------------------------------------------------------
{{/IF}}{{/EACH_ITEM}}{{IF:!MULTI}}
{{/IF}}Delivery : {{DELIVERY}}
Payment Terms : {{PAYMENT_TERMS}}
{{NOTES}}
*Note : Transit/Operational/Evaporation loss upto 0.5% will be to your A/c. Lifting to be done strictly within 30 days from the date of your confirmation OR after that it will be seller’s option to give balance quantity or not

${REVERT}

Remarks : D.O. will be issued only after receipt of the scan copy of your formal PO. In your PO all the above terms & conditions should be mentioned.${SIGN}`,
  },
  {
    key: 'exworks', name: 'Ex Works', kind: 'offer', sort: 3, builtin: true, active: true,
    hint: 'Ex stocks: delivered from one place to another',
    subject: '{{CUSTOMER_CODE}} : OFFER : {{PRODUCTS_UPPER}}{{IF:LOCATION_FROM}} : FROM {{LOCATION_FROM_UPPER}}{{/IF}}{{IF:LOCATION_TO}} : TO {{LOCATION_TO_UPPER}}{{/IF}}',
    columns: [], caption: '',
    delivery: 'Ready, Ex-Stocks',
    payment: 'IMMEDIATE after the lifting',
    body: `Dear {{CONTACT}},

Our offer is valid only {{VALIDITY}} / Our below offer is strictly subject to final reconfirmation from our end which please note / Subject to stocks remaining unsold

Please find our offer as under:-

{{EACH_ITEM}}Item : {{ITEM}}
Rate : @Rs.{{ITEM_RATE}}/Kg* + 18% IGST (9% CGST + 9% SGST){{IF:ITEM_FROM,LOCATION_TO}}, Delivered from {{ITEM_FROM}} to {{LOCATION_TO}}{{/IF}}{{IF:ITEM_FROM,!LOCATION_TO}}, Ex {{ITEM_FROM}}{{/IF}}{{IF:LOCATION_TO,!ITEM_FROM}}, Delivered to {{LOCATION_TO}}{{/IF}}
{{IF:ITEM_QTY}}Quantity : {{ITEM_QTY}}
{{/IF}}Delivery : {{ITEM_DELIVERY}}
{{IF:MULTI}}------------------------------------------------------------------------------------------------------------------------
{{/IF}}{{/EACH_ITEM}}{{IF:!ANY_QTY}}Quantity : QTY TO BE DISCUSSED - AS PER MUTUAL UNDERSTANDING
{{/IF}}[storage period for all above product is up to 60 days after that seller's option to cancel the order but if we decided to extend delivery period you have to lift]
{{NOTES}}
Payment : {{PAYMENT_TERMS}}
${REVERT}`,
  },
  {
    key: 'cipla', name: 'Tabular', kind: 'offer', sort: 4, builtin: true, active: true,
    hint: 'Rate table per litre (bulk tanker). Type rate and freight per KG; they are converted to litres by density',
    subject: '{{CUSTOMER_CODE}} : OFFER : {{PRODUCTS_UPPER}} : DELIVERED BASIS',
    columns: ['tanker', 'qty_req', 'location', 'basic_ltr', 'freight_ltr', 'delivered_ltr'],
    caption: '{{PRODUCTS}}{{IF:LOCATIONS}} ( {{LOCATIONS}} ){{/IF}} ; Specific Gravity : {{SPECIFIC_GRAVITY}}\nApproved Mfg : {{INPUT:Approved Mfg=TAIWAN}}',
    delivery: '( As per mutual understanding )',
    payment: '90 DAYS',
    body: `Dear {{CONTACT}},

We are pleased to offer as under:

[b][u]Item   : {{PRODUCTS_UPPER}} – in bulk tanker load[/u][/b]

[b][u]Rate    :[/u][/b]

[b][u][hl]Price mentioned rate are in litres[/hl][/u][/b]

{{OFFER_TABLE}}

[red][b]Delivery  : {{DELIVERY}}[/b][/red]

[storage period for all above product is up to 60 days after that seller's option to cancel the order but if we decided to extend delivery period you have to lift]

Payment Terms : {{PAYMENT_TERMS}}

[b]Validity :  Valid {{VALIDITY}}[/b]

[b]Please note the all the billings will be done in Kgs.[/b]

OPERATIONAL/EVAPORATION LOSS UP TO 0.5 % TO YOUR A/C
{{NOTES}}
NOTE:
   • We won’t be able to reserve the material until and unless we receive formal PO copy.
   • [b]Kindly raise PO in favour of CHEMNINE LLP  & CO, Mumbai address[/b]
   • Rs 2000/day detention charges will be levied if the tanker is not unloaded within 24 hours from the time it reaches your plant.
   • Delivery : [u]subject to availability of tankers on time[/u]${SIGN}`,
  },
  {
    key: 'direct', name: 'Direct', kind: 'offer', sort: 5, builtin: true, active: true,
    hint: 'Direct import offer (CIF, service charges); only what you fill in is shown',
    subject: '{{CUSTOMER_CODE}} : DIRECT IMPORT OFFER : {{PRODUCTS_UPPER}}{{IF:LOCATION_FROM}} : CIF EX {{LOCATION_FROM_UPPER}}{{/IF}}',
    columns: [], caption: '', delivery: '', payment: '',
    body: `Dear {{SALUTATION}},

Below direct import offer is strictly valid {{VALIDITY}} / Below direct import offer is subject to final reconfirmation from our supplier's end / Subject to our supplier's stocks remaining unsold.

As required by you, we are pleased to offer you as under:-

{{EACH_ITEM}}Item : {{ITEM}}
Rate : {{INPUT:Rate (USD per mt, e.g. USD $ 1360 Per mt CIF Ex-Jnpt)}}
Shipment : {{INPUT:Shipment (e.g. December-2026 shipment from China)}}
Payment : {{PAYMENT_TERMS}}
{{IF:ITEM_QTY}}Quantity : {{ITEM_QTY}}{{/IF}}{{IF:!ITEM_QTY}}Quantity : To be discussed{{/IF}}

{{/EACH_ITEM}}Plus

Our Service charges will be Rs.{{INPUT:Service charges (Rs per kg)=2.50}} per kg plus GST as applicable for arranging indent, survey, clearance, storage for 60 days, wharfage, Supervision of cargo handling etc.... Additional storage over and above 30 days will be charged @ Rs 1/- per kg per month + GST
{{NOTES}}
Note: On direct import all the losses to your A/c [All losses means – receipted loss, handling and operational loss during storage].
Demurrage (If any) will be to our A/c.

Please revert with your interest/order within the validity of the offer.${SIGN}`,
  },
  {
    key: 'withdraw', name: 'Offer withdrawn', kind: 'withdraw', sort: 90, builtin: true, active: true,
    hint: 'Sent when an offer is withdrawn',
    subject: '{{CUSTOMER_CODE}} : OFFER WITHDRAWN : {{PRODUCTS_UPPER}}',
    columns: [], caption: '', delivery: '', payment: '',
    body: `Dear {{CONTACT}},

With reference to our offer sent {{OFFERED_AT}} for:

{{EACH_ITEM}}• {{ITEM}} @Rs.{{ITEM_RATE}}/Kg*{{IF:ITEM_QTY}} · {{ITEM_QTY}}{{/IF}}
{{/EACH_ITEM}}
We hereby withdraw the said offer with immediate effect. Please treat it as cancelled; no order against it will be accepted.
{{REASON}}
We will revert with a fresh offer if required.

Regrets for the inconvenience.${SIGN}`,
  },
];

export const BUILTIN_KEYS = BUILTIN_FORMATS.map((f) => f.key);
const FIELDS = ['name', 'kind', 'hint', 'subject', 'body', 'columns', 'delivery', 'payment', 'caption'];

/** Defaults + what the database holds (edits to a built-in, hidden flags, formats an admin added). */
export function mergeFormats(rows = [], includeHidden = false) {
  const byKey = Object.fromEntries((rows || []).map((r) => [r.key, r]));
  const out = BUILTIN_FORMATS.map((d) => {
    const r = byKey[d.key];
    if (!r) return { ...d, overridden: false };
    const f = { ...d, overridden: true, active: r.active !== false };
    FIELDS.forEach((k) => { if (r[k] !== undefined && r[k] !== null) f[k] = r[k]; });
    if (f.key === 'cipla' && /^cipla$/i.test(String(f.name || '').trim())) f.name = 'Tabular';   // the format was called Cipla before
    return f;
  });
  (rows || []).filter((r) => !BUILTIN_KEYS.includes(r.key)).forEach((r) => out.push({
    columns: [], caption: '', delivery: '', payment: '', hint: '', ...r, builtin: false, overridden: false, active: r.active !== false,
  }));
  out.sort((a, b) => (a.sort || 50) - (b.sort || 50) || a.name.localeCompare(b.name));
  return includeHidden ? out : out.filter((f) => f.active);
}