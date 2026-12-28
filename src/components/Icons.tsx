import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

function baseProps(props: IconProps): IconProps {
  return {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    ...props,
  };
}

export function LogoMark(props: IconProps) {
  return (
    <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true" {...props}>
      <rect x="4.5" y="16" width="5.5" height="11" rx="2.4" fill="#8e949d" />
      <rect x="13.25" y="8" width="5.5" height="19" rx="2.4" fill="#eef0f2" />
      <rect x="22" y="12" width="5.5" height="15" rx="2.4" fill="#6f767f" />
      <circle cx="24.75" cy="5.5" r="2.7" fill="#dfe3e7" />
    </svg>
  );
}

export function SlidersIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 7h8M17 7h3M4 12h2M11 12h9M4 17h6M15 17h5" />
      <circle cx="14.5" cy="7" r="2.2" />
      <circle cx="8.5" cy="12" r="2.2" />
      <circle cx="12.5" cy="17" r="2.2" />
    </svg>
  );
}

export function SyncIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M20 7v5h-5" />
      <path d="M4 17v-5h5" />
      <path d="M6.1 8.4A7 7 0 0 1 18.8 7L20 12" />
      <path d="M17.9 15.6A7 7 0 0 1 5.2 17L4 12" />
    </svg>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12M10 11v5M14 11v5" />
    </svg>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14" />
    </svg>
  );
}

export function CalendarIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="4" y="5" width="16" height="15" rx="2.5" />
      <path d="M4 10h16M8 3v4M16 3v4" />
    </svg>
  );
}

export function HomeIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <polyline points="9 22 9 12 15 12 15 22" />
    </svg>
  );
}

export function MenuIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="18" x2="20" y2="18" />
    </svg>
  );
}

export function SettingsIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1h-12A2 2 0 0 1 4 11a2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 5.6 3.4a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33 1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82 1.65 1.65 0 0 0 1 1.51V21a2 2 0 0 1-2 2h-.09A1.65 1.65 0 0 0 12 22.8a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V21a2 2 0 0 1-2 2h-.09A1.65 1.65 0 0 0 12 22.8" />
    </svg>
  );
}

export function XIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

export function SunIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <circle cx="12" cy="12" r="5" />
      <line x1="12" y1="1" x2="12" y2="3" />
      <line x1="12" y1="21" x2="12" y2="23" />
      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
      <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
      <line x1="1" y1="12" x2="3" y2="12" />
      <line x1="21" y1="12" x2="23" y2="12" />
      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
      <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
    </svg>
  );
}

export function MoonIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79" />
    </svg>
  );
}

export function PinIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M10.07 17.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0L17 13.14V9a2 2 0 0 1 2-2V3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3c-1.1 0-2 .9-2 2h0c0 1.1.9 2 2 2h3a2 2 0 0 1 2 2v1a2 2 0 0 1-2 2 2 2 0 0 1-2-2h0c0-1.1-.9-2-2-2H7a2 2 0 0 1-2-2 2 2 0 0 1 2-2 2 2 0 0 1 2 2v0c0 1.1.89 2 1.99 2L10.07 17.06z" />
      <path d="M7 7.67V2a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <path d="M23 4v3a9 9 0 0 1-9 9h-3a1 1 0 0 0 0 2h3a9 9 0 0 1-9 9H4a1 1 0 0 0 0 2h3a9 9 0 0 1 9-9v3a1 1 0 0 0 0-2v-3a7 7 0 0 0 7-7h3a1 1 0 0 0 0-2h-3a7 7 0 0 0-7-7H4a1 1 0 0 0 0-2H1a9 9 0 0 1 9-9h3a1 1 0 0 0 0-2h-3a9 9 0 0 1 9-9h2a1 1 0 0 0 0-2H1a1 1 0 0 0 0 2h2a9 9 0 0 1 9 9h3a1 1 0 0 0 0-2" />
    </svg>
  );
}

export function SheetIcon(props: IconProps) {
  return (
    <svg {...baseProps(props)}>
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
      <path d="M4 10h16M4 15h16M10 4v16" />
    </svg>
  );
}
