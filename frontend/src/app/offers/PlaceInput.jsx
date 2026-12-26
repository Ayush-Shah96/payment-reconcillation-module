'use client';
import { useMemo } from 'react';
import ProductInput from './ProductInput';
import { PLACES } from '@/lib/offers/util';

/* A place box that works like the product box: type a few letters, Tab or Enter picks the highlighted place. Any other place can still be typed. */
export default function PlaceInput({ value, onChange, extra = [], placeholder = 'Mumbai, Kandla, Hazira…', label = 'Place' }) {
  const places = useMemo(() => [...new Set([...PLACES, ...extra.filter(Boolean)])].map((name) => ({ name, code: '' })), [extra]);
  return <ProductInput value={value} products={places} onChange={onChange} placeholder={placeholder} label={label} />;
}
