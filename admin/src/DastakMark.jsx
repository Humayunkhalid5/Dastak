// Dastak mark: two price tags overlapping to form a "D", with a signal dot
// (redrawn from the owner's logo, 2026-12-07) in the brand palette #1F365D,
// #005A9C, #60C1E5 and #A0E0EF. Flat SVG, transparent background.
// The same drawing is in public/favicon.svg and client/src/components/ui/DastakMark.jsx.
import { useId } from 'react';

export default function DastakMark({ size = 32, animated = false, className = '', title }) {
  const clip = `dm-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 200 200"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : 'true'}
      className={`dastak-mark ${animated ? 'dastak-mark--anim' : ''} ${className}`.trim()}
    >
      <defs>
      <clipPath id={clip}><path d="M20 12 H100 A88 88 0 0 1 100 188 H22 A8 8 0 0 1 14 180 V20 A8 8 0 0 1 20 12 Z"/></clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
      <path d="M6 6 H206 V150 H80 L6 80 Z" fill="#60C1E5" stroke="#60C1E5" strokeWidth="12" strokeLinejoin="round"/>
      <path d="M6 196 V140 L46 110 L206 62 V196 Z" fill="#005A9C" stroke="#005A9C" strokeWidth="12" strokeLinejoin="round"/>
      <rect x="0" y="0" width="82" height="78" rx="28" transform="translate(64 72) rotate(-18)" fill="#3D8FC7" opacity="0.92"/>
      <rect x="0" y="0" width="82" height="78" rx="28" transform="translate(64 72) rotate(-18)" fill="none" stroke="#A0E0EF" strokeWidth="2.5"/>
      <path d="M100 188 A88 88 0 0 0 188 100" fill="none" stroke="#1F365D" strokeWidth="16" opacity="0.22"/>
      </g>
      <circle cx="34" cy="34" r="6.5" fill="#fff"/>
      <circle cx="38" cy="162" r="6.5" fill="#fff"/>
      <path d="M33 166 C18 170 14 184 26 186 C34 187 42 178 44 168" fill="none" stroke="#A0E0EF" strokeWidth="2.5" strokeLinecap="round"/>
      <path d="M182 48 A88 88 0 0 1 194 96" fill="none" stroke="#A0E0EF" strokeWidth="3" strokeLinecap="round"/>
      <circle cx="166" cy="32" r="15" fill="#fff"/>
      <circle cx="166" cy="32" r="11" fill="#A0E0EF"/>
      <circle cx="166" cy="32" r="11" fill="none" stroke="#60C1E5" strokeWidth="2"/>
    </svg>
  );
}
