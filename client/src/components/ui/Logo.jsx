import DastakMark from './DastakMark';

// The 3D Dastak mark. Kept as LogoMark so every existing caller picks it up.
export function LogoMark({ size = 32, animated = false, className = '' }) {
  return <DastakMark size={Math.round(size * 1.15)} animated={animated} className={className} />;
}

export default function Logo({ size = 28, showWord = true, className = '', subtitle }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <LogoMark size={size} />
      {showWord && (
        <span className="grid leading-none">
          <span className="text-[19px] font-bold tracking-[-0.04em] text-ink">
            Dastak
          </span>
          {subtitle && <span className="mt-1 text-[11px] font-medium text-subtle">{subtitle}</span>}
        </span>
      )}
    </span>
  );
}
