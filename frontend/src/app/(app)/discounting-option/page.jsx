'use client';
import DiscountingTab from '../forecast/DiscountingTab';

export default function DiscountingOptionPage() {
  return (
    <div className="p-4 md:p-5 flex flex-col gap-4 h-full min-h-0 overflow-y-auto bg-[#f4f3ef]">
      <div className="shrink-0">
        <h2 className="text-[15px] font-semibold text-gray-900">Discounting Option</h2>
      </div>
      <DiscountingTab />
    </div>
  );
}
