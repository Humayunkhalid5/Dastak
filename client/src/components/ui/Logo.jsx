import markUrl from '../../assets/dastak-mark.svg';

// Dastak mark: the app tile with the "D", signal waves and the door knocker,
// drawn in the UI palette (#1F365D, #005A9C, #60C1E5, #A0E0EF) as one vector
// (src/assets/dastak-mark.svg). It rests muted and lights up on hover
// (see .dastak-mark in index.css).
export function LogoMark({ size = 32, animated = false, className = '' }) {
  return (
    <img
      src={markUrl}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable="false"
      decoding="async"
      className={`dastak-mark ${animated ? 'logo-mark-anim' : ''} ${className}`.trim()}
      style={{ width: size, height: size }}
    />
  );
}

export default function Logo({ size = 28, showWord = true, className = '', subtitle }) {
  return (
    <span className={`dastak-logo inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark size={size} />
      {showWord && (
        <span className="grid leading-none">
          <span className="dastak-wordmark text-[18px] font-extrabold uppercase tracking-[0.02em]">
            Dastak
          </span>
          {subtitle && <span className="mt-1 text-[11px] font-medium text-subtle">{subtitle}</span>}
        </span>
      )}
    </span>
  );
}
