/* The voucher sheet as Excel: the server builds it from what the salesman approved. */
import { apiFetch } from '@/lib/shared/apiFetch';
import { responseError } from '@/lib/shared/format';

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function fetchVoucherSheet(receiptIds) {
  const response = await apiFetch('/api/reconciliation/sales/vouchers.xlsx', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receiptIds }) });
  if (!response.ok) throw await responseError(response, 'Could not prepare the Excel file');
  const blob = await response.blob();
  const name = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') || '')?.[1] || 'Voucher_sheet.xlsx';
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { blob, name, base64: btoa(binary) };
}

export async function downloadVoucherSheet(receiptIds) {
  const { blob, name } = await fetchVoucherSheet(receiptIds);
  const href = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href, download: name });
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(href), 1000);
}
