// Renders the light markdown AI replies use (**bold**, `code`) as React elements.
// No HTML is ever injected, so a reply cannot carry markup or script.
export default function AiText({ text, className = 'whitespace-pre-line' }) {
  const parts = String(text || '').split(/(\*\*[^*\n]+?\*\*|`[^`\n]+?`)/g);
  return (
    <p className={className}>
      {parts.map((part, index) => {
        if (/^\*\*[^*\n]+\*\*$/.test(part)) return <strong key={index}>{part.slice(2, -2)}</strong>;
        if (/^`[^`\n]+`$/.test(part)) return <code key={index}>{part.slice(1, -1)}</code>;
        return part;
      })}
    </p>
  );
}
