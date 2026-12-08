import markUrl from '../../assets/dastak-mark.svg';

// Dastak mark: the green app tile with the "D", signal waves and the gold
// door knocker. It is one fixed-colour vector (src/assets/dastak-mark.svg),
// so it looks the same in light and dark mode.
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
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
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
