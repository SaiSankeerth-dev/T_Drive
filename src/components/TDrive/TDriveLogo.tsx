import React from "react";

export const TDriveLogo: React.FC<{ size?: number; showText?: boolean }> = ({
  size = 32,
  showText = true,
}) => (
  <div className="inline-flex items-center gap-2.5 select-none">
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      <rect width="64" height="64" rx="16" fill="#0B57D0" />
      <path d="M32 12L52 46H38L32 35L26 46H12L32 12Z" fill="#FFFFFF" />
      <path d="M24 38L43 24L35 46L30 40L24 38Z" fill="#7FCFFF" />
    </svg>
    {showText && (
      <span className="text-[21px] font-medium tracking-tight text-[#444746]">
        T-Drive
      </span>
    )}
  </div>
);
