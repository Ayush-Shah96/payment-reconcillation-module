'use client';
import { useRef, useState } from 'react';

// Files are in frontend/public/demo. One video per voice: browsers cannot switch the audio track inside a single file.
const DRIVE_URL = 'https://drive.google.com/file/d/1tfu0s6-NQCVwyFf1oZECudXgW7EA-kSX/view?usp=drive_link';
const LANGUAGES = [['en', 'English'], ['hi', 'हिन्दी'], ['gu', 'ગુજરાતી']];

/** Settings > Demo: a walkthrough of the application, played inside the app. Open to every user. */
export default function AppDemo() {
  const [lang, setLang] = useState('en');
  const [failed, setFailed] = useState(false);
  const video = useRef(null);
  const resume = useRef(null);

  function choose(next) {
    if (next === lang) return;
    const v = video.current;
    // Keep an earlier saved position if the next video is clicked away before it has loaded.
    if (v && !resume.current) resume.current = { time: v.currentTime, playing: !v.paused && !v.ended, rate: v.playbackRate };
    setFailed(false); setLang(next);
  }
  // Carry on from the same moment after the language changes.
  function onLoaded(e) {
    const v = e.currentTarget;
    const at = resume.current;
    resume.current = null;
    if (v.textTracks[0]) v.textTracks[0].mode = 'showing';
    if (!at) return;
    v.currentTime = at.time; v.playbackRate = at.rate;
    if (at.playing) v.play().catch(() => {});
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-[14px] font-bold text-slate-900">Application demo</h2><p className="text-[11px] text-slate-500">A short walkthrough using sample data. <a href={DRIVE_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-blue-700 underline">Open the video in Google Drive</a></p></div>
        <div className="flex gap-1" role="group" aria-label="Voice and subtitle language">{LANGUAGES.map(([code, label]) => (
          <button key={code} type="button" aria-pressed={lang === code} onClick={() => choose(code)}
            className={`rounded-lg border px-3 py-1.5 text-[12px] font-semibold ${lang === code ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'}`}>{label}</button>
        ))}</div>
      </div>
      <video key={lang} ref={video} controls playsInline preload="metadata" poster="/demo/poster.jpg" className="aspect-video w-full rounded-lg bg-black"
        onLoadedMetadata={onLoaded}>
        <source src={`/demo/collections-demo-${lang}.mp4`} type="video/mp4" onError={() => setFailed(true)} />
        <track kind="subtitles" src={`/demo/collections-demo-${lang}.vtt`} srcLang={lang} label={LANGUAGES.find(([c]) => c === lang)[1]} default />
      </video>
      {failed && <p role="alert" className="forecast-inline-error">The demo video could not be loaded. Check that the files in frontend/public/demo were deployed.</p>}
    </div>
  );
}
