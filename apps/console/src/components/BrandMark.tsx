import type { SVGProps } from "react";

/** Custom Noodlecup brand mark matching Lucide stroke geometry. */
export function BrandMark({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M4 11h16" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M9 18h6" />
      <path d="M9 4c0 1.5 1 2 1 3.5" />
      <path d="M13.5 3.5c0 1.5 1 2 1 3.5" />
    </svg>
  );
}
