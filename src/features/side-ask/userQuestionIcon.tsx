/** 「用户 + 问号」图标，线宽与圆角沿用 lucide 的图形语言。 */
const PATHS = [
  "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  "M2 21v-1a6 6 0 0 1 6-6h2.5",
  "M15.5 14.5a2.5 2.5 0 1 1 3.3 2.37c-.48.17-.8.62-.8 1.13v.5",
  "M18 21h.01",
];

export const USER_QUESTION_SVG_HTML = `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS.map((d) => `<path d="${d}"/>`).join("")}</svg>`;

export function UserQuestionIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {PATHS.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
