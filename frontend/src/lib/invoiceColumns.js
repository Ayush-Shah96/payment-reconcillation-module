import { formatCurrency, formatDate } from '@/lib/utils';
function extraField(name) {
    return (inv) => {
        if (!inv.extraFields)
            return '—';
        const v = inv.extraFields[name];
        return v !== undefined && v !== null ? String(v) : '—';
    };
}
// Columns that should only appear in internal mode
const INTERNAL_ONLY_IDS = new Set(['salesman', 'productManager']);
export const ALL_COLUMNS = [
    {
        id: 'invoiceNo',
        label: 'Invoice No',
        default: true,
        textWidth: 18,
        canvasWidth: 240,
        getTextValue: (inv) => inv.invoiceNumber || '',
    },
    {
        id: 'invoiceDate',
        label: 'Invoice Date',
        default: true,
        textWidth: 14,
        canvasWidth: 160,
        getTextValue: (inv) => formatDate(inv.invoiceDate) || '—',
    },
    {
        id: 'dueDate',
        label: 'Due Date',
        default: true,
        textWidth: 14,
        canvasWidth: 160,
        getTextValue: (inv) => formatDate(inv.dueDate) || '—',
    },
    {
        id: 'invoiceAmt',
        label: 'Invoice Amt',
        default: true,
        textWidth: 16,
        canvasWidth: 180,
        getTextValue: (inv) => formatCurrency(inv.invoiceAmount),
        align: 'right',
    },
    {
        id: 'outstanding',
        label: 'Outstanding',
        default: true,
        textWidth: 16,
        canvasWidth: 200,
        getTextValue: (inv) => formatCurrency(inv.outstandingAmount),
        align: 'right',
    },
    {
        id: 'daysOverdue',
        label: 'Days Overdue',
        default: true,
        textWidth: 14,
        canvasWidth: 160,
        getTextValue: (inv) => inv.daysOverdue >= 0 ? `${inv.daysOverdue}d` : 'Not Due',
        align: 'right',
    },
    {
        id: 'creditPeriod',
        label: 'Credit Period',
        default: true,
        textWidth: 14,
        canvasWidth: 140,
        getTextValue: (inv) => inv.creditPeriod > 0 ? `${inv.creditPeriod}d` : '—',
        align: 'right',
    },
    {
        id: 'itemDesc',
        label: 'Item Description',
        default: false,
        textWidth: 24,
        canvasWidth: 280,
        getTextValue: (inv) => {
            if (!inv.extraFields)
                return '—';
            const v = inv.extraFields['Item Description'];
            return v ? String(v) : inv.extraFields['Item Desc'] ? String(inv.extraFields['Item Desc']) : '—';
        },
    },
    {
        id: 'itemCode',
        label: 'Item Code',
        default: false,
        textWidth: 16,
        canvasWidth: 180,
        getTextValue: (inv) => {
            if (!inv.extraFields)
                return '—';
            const v = inv.extraFields['Item Code'];
            return v ? String(v) : '—';
        },
    },
    {
        id: 'quantity',
        label: 'Quantity',
        default: false,
        textWidth: 12,
        canvasWidth: 120,
        getTextValue: extraField('Quantity'),
        align: 'right',
    },
    {
        id: 'branch',
        label: 'Branch',
        default: false,
        textWidth: 16,
        canvasWidth: 160,
        getTextValue: extraField('Branch'),
    },
    {
        id: 'customerCode',
        label: 'Customer Code',
        default: false,
        textWidth: 16,
        canvasWidth: 160,
        getTextValue: extraField('Customer Code'),
    },
    {
        id: 'entryType',
        label: 'Entry Type',
        default: false,
        textWidth: 14,
        canvasWidth: 130,
        getTextValue: extraField('Entry Type'),
    },
    {
        id: 'location',
        label: 'Location',
        default: false,
        textWidth: 14,
        canvasWidth: 140,
        getTextValue: extraField('Location'),
    },
    {
        id: 'poNumber',
        label: 'PO Number',
        default: true,
        textWidth: 16,
        canvasWidth: 160,
        getTextValue: extraField('PO Number'),
    },
    {
        id: 'poDate',
        label: 'PO Date',
        default: true,
        textWidth: 14,
        canvasWidth: 140,
        getTextValue: extraField('PO Date'),
    },
    {
        id: 'fileNo',
        label: 'File No',
        default: false,
        textWidth: 16,
        canvasWidth: 150,
        getTextValue: extraField('File No'),
    },
    {
        id: 'overdueDocDate',
        label: 'Overdue Days (Doc)',
        default: false,
        textWidth: 16,
        canvasWidth: 160,
        getTextValue: extraField('Overdue Days (Doc Date)'),
        align: 'right',
    },
    {
        id: 'salesman',
        label: 'Salesman',
        default: false,
        internalOnly: true,
        textWidth: 16,
        canvasWidth: 160,
        getTextValue: extraField('Salesman'),
    },
    {
        id: 'productManager',
        label: 'Product Manager',
        default: false,
        internalOnly: true,
        textWidth: 16,
        canvasWidth: 170,
        getTextValue: extraField('Product Manager'),
    },
];
export const EXT_PREFIX = 'ext:';
const STORAGE_KEY_EXT = 'invoice_columns';
const STORAGE_KEY_INT = 'invoice_columns_internal';
const STORAGE_KEY_PO_FIELDS_MIGRATED = 'invoice_columns_po_fields_migrated_v2';
function storageKey(mode) {
    return mode === 'internal' ? STORAGE_KEY_INT : STORAGE_KEY_EXT;
}
/** Return all column IDs valid for the given mode (excludes internalOnly in external mode) */
function getValidColumnIds(mode) {
    const ids = ALL_COLUMNS
        .filter(c => mode === 'internal' || !c.internalOnly)
        .map(c => c.id);
    return new Set(ids);
}
/** Return default-enabled column IDs for the given mode */
function getDefaultColumnIds(mode) {
    return ALL_COLUMNS
        .filter(c => c.default && (mode === 'internal' || !c.internalOnly))
        .map(c => c.id);
}
export function getEnabledColumns(mode = 'external') {
    if (typeof window === 'undefined')
        return getDefaultColumnIds(mode);
    const valid = getValidColumnIds(mode);
    try {
        const stored = localStorage.getItem(storageKey(mode));
        if (stored) {
            const parsed = JSON.parse(stored);
            const enabled = parsed.filter((id) => valid.has(id) || id.startsWith(EXT_PREFIX));
            // Ensure both PO fields appear in Format 1 for existing users.
            // This is a one-time migration; users can still hide either field
            // afterwards through the invoice-column settings.
            if (mode === 'external' && localStorage.getItem(STORAGE_KEY_PO_FIELDS_MIGRATED) !== 'true') {
                for (const id of ['poNumber', 'poDate']) {
                    if (!enabled.includes(id))
                        enabled.push(id);
                }
                localStorage.setItem(STORAGE_KEY_PO_FIELDS_MIGRATED, 'true');
                localStorage.setItem(storageKey(mode), JSON.stringify(enabled));
            }
            return enabled;
        }
        if (mode === 'external')
            localStorage.setItem(STORAGE_KEY_PO_FIELDS_MIGRATED, 'true');
    }
    catch { }
    return getDefaultColumnIds(mode);
}
export function setEnabledColumns(ids, mode = 'external') {
    if (typeof window === 'undefined')
        return;
    localStorage.setItem(storageKey(mode), JSON.stringify(ids));
}
export function getColumnDef(id, mode = 'external') {
    const found = ALL_COLUMNS.find((c) => c.id === id);
    if (found) {
        if (mode === 'external' && found.internalOnly)
            return undefined;
        return found;
    }
    // Dynamic extra field column
    if (id.startsWith(EXT_PREFIX)) {
        const fieldName = id.slice(EXT_PREFIX.length);
        return {
            id,
            label: fieldName,
            default: false,
            textWidth: 18,
            canvasWidth: 180,
            getTextValue: extraField(fieldName),
        };
    }
    return undefined;
}
/** Prefix for a dynamic extra field column ID */
export function extraFieldColumnId(fieldName) {
    return `${EXT_PREFIX}${fieldName}`;
}
/** Check if a column ID refers to a dynamic extra field */
export function isExtraFieldColumn(id) {
    return id.startsWith(EXT_PREFIX);
}
/** Get all ALL_COLUMNS excluding internalOnly for the given mode */
export function getAllColumnDefs(mode) {
    return ALL_COLUMNS.filter(c => mode === 'internal' || !c.internalOnly);
}
/** Internal-only column IDs */
export function getInternalOnlyIds() {
    return ALL_COLUMNS.filter(c => c.internalOnly).map(c => c.id);
}
