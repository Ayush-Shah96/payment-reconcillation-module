'use client';
import { useSession } from 'next-auth/react';
import { useEffectiveSession } from '@/lib/effective-session';

/* Uploading files is for administrators and super administrators only (the server enforces it; this hides the buttons). */
export function useCanUpload() {
  const { data: session } = useSession();
  const { effectiveUser, isImpersonating } = useEffectiveSession();
  const role = String((isImpersonating ? effectiveUser?.role : session?.user?.role) || '').toUpperCase();
  return ['ADMIN', 'SUPER_ADMIN', 'SUPERADMIN'].includes(role);
}

/* Bank statements, ledgers and cheque entries: every accountant may upload them, as well as administrators. */
export function useCanUploadAccounts() {
  const { data: session } = useSession();
  const { effectiveUser, isImpersonating } = useEffectiveSession();
  const role = String((isImpersonating ? effectiveUser?.role : session?.user?.role) || '').toUpperCase();
  return ['ADMIN', 'SUPER_ADMIN', 'SUPERADMIN', 'ACCOUNTANT', 'ACCOUNTS'].includes(role);
}
