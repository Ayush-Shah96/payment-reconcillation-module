'use client';
export function SkeletonCard({ cols = 4 }) {
    return (<div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
      {Array.from({ length: cols }).map((_, i) => (<div key={i} className="bg-white border border-gray-200 rounded-lg px-3 py-2.5 animate-pulse">
          <div className="h-2.5 bg-gray-200 rounded w-16 mb-2"/>
          <div className="h-4 bg-gray-200 rounded w-20 mb-1.5"/>
          <div className="h-2 bg-gray-200 rounded w-12"/>
        </div>))}
    </div>);
}
export function SkeletonToolbar() {
    return (<div className="bg-white border border-gray-200 rounded-lg px-3 py-2 shadow-sm animate-pulse flex items-center gap-2">
      <div className="h-7 bg-gray-200 rounded-full w-44"/>
      <div className="h-6 bg-gray-200 rounded-full w-14"/>
      <div className="h-6 bg-gray-200 rounded-full w-16"/>
      <div className="h-6 bg-gray-200 rounded-full w-12"/>
      <div className="ml-auto h-6 bg-gray-200 rounded-lg w-24"/>
      <div className="h-6 bg-gray-200 rounded-lg w-20"/>
    </div>);
}
export function SkeletonTableRows({ rows = 6, cols = 7 }) {
    return (<div className="bg-white border border-gray-200 rounded-lg overflow-hidden shadow-sm animate-pulse">
      <div className="bg-gray-100 border-b border-gray-200 px-4 py-2.5 flex gap-4">
        {Array.from({ length: cols }).map((_, i) => (<div key={i} className="h-2.5 bg-gray-200 rounded w-16"/>))}
      </div>
      <div className="divide-y divide-gray-100">
        {Array.from({ length: rows }).map((_, r) => (<div key={r} className="flex gap-4 px-4 py-3">
            {Array.from({ length: cols }).map((_, c) => (<div key={c} className={`h-3 bg-gray-200 rounded ${c === 0 ? 'w-32' : c === 1 ? 'w-24' : c === 2 ? 'w-16' : c === 3 ? 'w-20' : c === 4 ? 'w-14' : c === 5 ? 'w-16' : 'w-12'}`}/>))}
          </div>))}
      </div>
    </div>);
}
export function SkeletonFullPage({ cardCols = 4, tableCols = 7 }) {
    return (<div className="p-4 md:p-5 flex flex-col gap-3 h-full overflow-y-auto bg-[#f4f3ef]">
      <SkeletonCard cols={cardCols}/>
      <SkeletonToolbar />
      <SkeletonTableRows cols={tableCols}/>
    </div>);
}
