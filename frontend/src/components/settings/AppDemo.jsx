'use client';

// The walkthrough is kept on Google Drive, so no video files ship with the application.
const VIDEO_ID = '1tfu0s6-NQCVwyFf1oZECudXgW7EA-kSX';
const DRIVE_URL = `https://drive.google.com/file/d/${VIDEO_ID}/view?usp=drive_link`;

/** Settings > Demo: a walkthrough of the application. Open to every user. */
export default function AppDemo() {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-[14px] font-bold text-slate-900">Application demo</h2><p className="text-[11px] text-slate-500">A short walkthrough of the application.</p></div>
        <a href={DRIVE_URL} target="_blank" rel="noreferrer" className="rounded-lg border border-blue-700 bg-blue-700 px-3 py-1.5 text-[12px] font-semibold text-white">Open video</a>
      </div>
      <iframe title="Application demo video" src={`https://drive.google.com/file/d/${VIDEO_ID}/preview`} allow="autoplay; fullscreen" allowFullScreen className="aspect-video w-full rounded-lg border border-slate-200 bg-black" />
    </div>
  );
}
