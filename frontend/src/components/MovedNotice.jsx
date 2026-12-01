'use client';
import { useState } from 'react';
// Change this to your new deployment URL
export const NEW_APP_URL = 'https://9x9mm1k5-3000.inc1.devtunnels.ms/';
export default function MovedNotice() {
    const [copied, setCopied] = useState(false);
    async function copyUrl() {
        try {
            await navigator.clipboard.writeText(NEW_APP_URL);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }
        catch {
            // Fallback for browsers that block the Clipboard API
            const input = document.createElement('input');
            input.value = NEW_APP_URL;
            document.body.appendChild(input);
            input.select();
            document.execCommand('copy');
            document.body.removeChild(input);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }
    }
    return (<main className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-lg rounded-2xl bg-white p-8 shadow-sm border border-gray-200 text-center">
        <h1 className="text-2xl font-semibold text-gray-900">This app has moved</h1>
        <p className="mt-3 text-gray-600">
          Collections is now available at a new address. Please update your bookmarks and links.
        </p>

        <div className="mt-6 flex items-center gap-2 rounded-lg border border-gray-300 bg-gray-50 p-2">
          <a href={NEW_APP_URL} className="flex-1 truncate text-left text-sm font-medium text-blue-600 hover:underline">
            {NEW_APP_URL}
          </a>
          <button type="button" onClick={copyUrl} className="shrink-0 rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-700">
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </div>

        <a href={NEW_APP_URL} className="mt-6 inline-block rounded-md bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700">
          Go to new site
        </a>
      </div>
    </main>);
}
