export const DEFAULT_TEMPLATES = {
    email_ext: {
        subject: 'Outstanding and Upcoming Invoice Payments — {{OUR_COMPANY_NAME}}',
        body: `Dear {{CUSTOMER_NAME}},

We hope this message finds you well.

Please review the following outstanding invoice details:

{{OVERDUE_TABLE}}

{{NOT_DUE_TABLE}}

We request you to kindly arrange settlement of due invoices at the earliest and ensure that upcoming payments are made by their respective due dates. If any payment has already been made, please share the transaction details so that we may update our records accordingly.

Should you require any clarification, please feel free to contact us.`,
    },
    email_ext_notdue: {
        subject: 'Outstanding and Upcoming Invoice Payments — {{OUR_COMPANY_NAME}}',
        body: `Dear {{CUSTOMER_NAME}},

We hope this message finds you well.

This is a courteous reminder that the following invoice(s) are currently overdue, with an outstanding total of ₹{{OVERDUE_TABLE_TOTAL}}.

{{OVERDUE_TABLE}}

In addition, the following invoice(s) are upcoming and will require payment by their respective due dates. The total amount of these future payments is ₹{{NON_OVERDUE_TABLE_TOTAL}}.

{{NON_OVERDUE_TABLE}}

We request you to kindly arrange settlement of the overdue invoices at the earliest and ensure that upcoming payments are made by their respective due dates. If any payment has already been made, please share the transaction details so that we may update our records accordingly.

Should you require any clarification, please feel free to contact us.`,
    },
    email_int: {
        subject: 'Internal Follow-up — {{CUSTOMER_NAME}} Outstanding',
        body: `Team,

Please note that {{CUSTOMER_NAME}} has outstanding invoice(s) totaling ₹{{TOTAL_OUTSTANDING_AMOUNT}} with {{MAX_DAYS_OVERDUE}} days overdue.

{{OVERDUE_TABLE}}

Kindly arrange an urgent follow-up and update the commitment date in the system.

Regards,
Collections Team`,
    },
    email_esc: {
        subject: 'Escalation — {{CUSTOMER_NAME}} Overdue ₹{{OVERDUE_AMOUNT}}',
        body: `Dear Team,

This is to escalate the collection matter for {{CUSTOMER_NAME}}.

Total Overdue: ₹{{OVERDUE_AMOUNT}} ({{MAX_DAYS_OVERDUE}} days)

{{OVERDUE_TABLE}}

Immediate action required. Please loop in the account manager and senior management.

Regards,
{{OUR_COMPANY_NAME}} Collections`,
    },
    email_f4: {
        subject: 'Gentle Reminder — Outstanding Invoice(s) for {{CUSTOMER_NAME}}',
        body: `Dear {{CUSTOMER_NAME}},

We hope this message finds you well.

This is a gentle reminder regarding the following outstanding invoice(s) with your organisation:

{{OVERDUE_TABLE}}

We would appreciate your prompt attention to this matter. If payment has already been made, kindly share the transaction details for our records.

For any assistance, please do not hesitate to contact us.

Warm regards,
{{OUR_COMPANY_NAME}} Collections Team`,
    },
    email_f5: {
        subject: 'Overdue Account — {{CUSTOMER_NAME}}',
        body: `Dear {{CUSTOMER_NAME}},

Our records indicate that the following invoice(s) remain unpaid as on {{TODAY}}:

{{OVERDUE_TABLE}}

Kindly arrange the payment at the earliest or share the expected payment date with us.

We value your relationship and would appreciate your cooperation in clearing this balance.

Regards,
{{OUR_COMPANY_NAME}} Collections Team`,
    },
    wa_ext: {
        subject: '',
        body: `Dear {{CUSTOMER_NAME}},

This is a reminder for your outstanding invoice(s) totaling *₹{{TOTAL_OUTSTANDING_AMOUNT}}*.

Kindly arrange payment at the earliest.

{{OVERDUE_TABLE}}

Regards,
{{OUR_COMPANY_NAME}}`,
    },
    wa_int: {
        subject: '',
        body: `Team,

*{{CUSTOMER_NAME}}* has outstanding invoices totaling *₹{{TOTAL_OUTSTANDING_AMOUNT}}* ({{MAX_DAYS_OVERDUE}} days overdue).

Please follow up urgently.

Regards`,
    },
    wa_sr: {
        subject: '',
        body: `Hi,

Request follow-up with *{{CUSTOMER_NAME}}* for outstanding amount of *₹{{TOTAL_OUTSTANDING_AMOUNT}}*.

Kindly share expected payment date.

Regards,
{{OUR_COMPANY_NAME}}`,
    },
};
